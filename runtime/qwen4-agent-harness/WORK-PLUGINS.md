# DSH work extensions

## Start

- `dsh.cmd`: work extensions enabled.
- `dsh.cmd --basic`: original minimal tools, no work-extension patch.
- `dsh.cmd --read-only`: search, text fetch and read-only document tools; browser MCP disabled.
- `dsh.cmd --workspace "C:\some\project"`: select an existing work directory.
- `/new`: new model session. `/session`: show resumable session ID. `/exit`: quit.

## Updating the official runtime

Pin `@deepseek-ai/dsh`, `@deepseek-ai/dsh-app-boot` (diagnostics) and `@deepseek-ai/dsh-tools` (search) to the same exact version, currently `0.3.0-rc.3`. Keep `@deepseek-ai/dsh-llm` transitive. Check the CLI's Node engine range, refresh the lockfile, run `npm ci --include=optional` in the harness and run the desktop tests with a compatible Node. Keep the official headless profile; do not patch installed sources.

For DSH 0.3.0-rc.3, keep Union Search 0.41.81 and its plugin-scoped npm overrides. Its optional peers only cover DSH through 0.3.0-rc.1. Remove the overrides when the plugin advertises the installed DSH version, then retest tool registration and review newly introduced engines before enabling them. Recheck the security pins for the CUA MCP server, upstream skill archives and semver against upstream on each upgrade.

On Windows x64, `npm ci --include=optional` in the harness verifies the bundled `catcake-cua-win32-x64-0.3.0-rc.3.tgz` against the lockfile and installs it in `node_modules/catcake-cua-win32-x64/`. For regular source installs, use `npm ci --omit=dev --include=optional` to skip 7zip and esbuild. No separate DSH Desktop, SDK or build is needed.

After upgrades, recheck the official pointer and live `app-cast` frames in the existing CatCake Electron chat. Only preview windows approved for the visible session on a working GPU. The preview can be moved, resized and closed; stop it when chat is hidden, the session changes or the task ends. Never automatically stream video to the model. Verify basic CUA without the optional package or GPU. Keep CUA disabled outside desktop chat.

Maintainers only: when upgrading DSH or changing `dsh-chat-preload.cjs`, [run `build:cua` and refresh the lockfile](../../DEPLOYMENT.md#build-cua). Ship only project code, the lockfile and the pinned `.tgz`, never the installer or a local harness containing credentials or sessions.

Keep app approvals scoped to the DSH session, require separate approval for system input each turn that needs it, and redact `cua/operation-submit` progress. Retire the `tools/pre-execute` permission check for `typeText`, `paste` and `scroll` once upstream covers implicit system input.

## Enabled capabilities

1. `parallel-web-search.mjs` batches public queries (default 8) through Union Search (`web.searchProvider: ddg` is the provider ID for both Bing and DuckDuckGo) and the anonymous Exa MCP index (`exa-public`). No Web Search Pro installation is required. `web_search` waits up to 8 seconds, allowing 1.5 seconds after a strong lexical match per query. `cutoff` means that grace period elapsed, not that an engine failed. It merges HTTP(S) sources by URL ignoring fragments, ranks by query overlap, provider rank and cross-engine agreement, then interleaves queries. Engine counts are before cross-engine deduplication; a hit is not proof of relevance. `parallel-union-search.mjs` adapts `dsh-union-search` so `multi_search`, `advanced_search`, `platform_search` and `video_search` can overlap with `web_search` in the same model step. A transport ignoring cancellation still occupies its pool slot until it settles.
2. Official `dsh-tool-web` uses the `http` provider for `web_fetch`, independently of Union's structured `advance_fetch` (15 seconds per request). `public-web-policy.mjs` checks native tool URLs with Union's public-target validator before dispatch. The underlying HTTP provider itself permits local addresses; this DNS preflight is not network isolation.
3. Microsoft `@playwright/mcp` 0.0.86: isolated, headless Edge; page reading, navigation, interactions and PDF capability. No extension connection, personal profile, saved authentication or clipboard permission. Service workers and page-defined WebMCP tools disabled. Browser state is discarded when the one-task headless process exits, even when the DSH conversation is resumed.
4. Local document MCP: read_document and inspect_spreadsheet, using MarkItDown 0.1.10 and openpyxl. Restricted to resolved files in the selected workspace, 50 MiB compressed file cap and 200 MiB Office archive expansion cap. No remote URI conversion or cloud OCR. This is a small local integration, not a separately published Microsoft MCP server.
5. Local Office runtime: python-docx, openpyxl, python-pptx, pypdf and Pillow. Generates documents through DSH's existing sandboxed shell and file tools. Dependency pins are in requirements-work.txt; the environment is .venv-work.
6. Official skill discovery/load: limited to [bundled work skills](work-skills) by default, not all personal Cursor/Codex skills. [Academic research](work-skills/academic-research/SKILL.md) uses GB/T 7714 numbered references and provides DOI-free BibTeX on request.
7. Local work-environment plugin: registers DSH_WORK_PYTHON with DSH's managed shell environment. Simply inheriting this variable does not work because DSH rebuilds its DSH_* namespace.
8. Existing native file read/write/edit, shell, todo tracking, session persistence and context handling remain available. They are existing DSH capabilities, not newly installed third-party plugins.

## Public search routes

DSH treats non-2xx HTTP responses and Playwright navigation to a verification page as successful tool results. The work profile uses `tools/pre-execute` and `tools/post-execute` to flag known access failures, skip waits on blocked pages, and suppress further reads with the same tool and URL (ignoring fragments) after a timeout or refusal in that turn. The model can choose another reader or public source; no failed URL is automatically forwarded to an index. Retire this adapter when the profile supplies equivalent public-target, retry and challenge policies.

`platform_search` advertises the enabled IDs from `web-search-free.platforms`. `hn` means Hacker News. Union's V2EX endpoint filters its hot feed, not all posts. When a native search fails, stalls or returns no links, the adapter reserves half of the 8-second budget for a site-scoped index lookup. Xiaohongshu, Weibo and Zhihu use the index directly. Indexed results are marked in `note`; they are not evidence of an account login or a live read. `web_call` account sessions, permissions and cooldowns are separate.

`exa-public` sends public keywords to the anonymous Exa MCP endpoint, never using the credential-aware `exa` engine. To opt out of this route, remove `exa-public` from `parallel-web-search.engines` and set `web-search-free.publicIndexEnabled: false`. This also removes index-only platforms. Named engines and video sources are not substituted with the index. The separate community MCP below has its own switch.

## Public community MCP (Windows)

The **微信公众号 · 小黑盒 · Linux.do MCP** connector runs `community_tools.py` in a separate Python 3.12 environment. `mcp__community__wechat_article_search` sends public keywords to Exa's public index, returns only `mp.weixin.qq.com` article links and search metadata, and does not sign in to WeChat. The index is not exhaustive. To install on a new machine, run from this directory:

```powershell
uv venv --python 3.12 runtime/community-mcp
uv pip install --python runtime/community-mcp/Scripts/python.exe -r requirements-community.txt
```

`mcp__community__linuxdo_search` sends public keywords to Exa and returns deduplicated Linux.do topic IDs, links and snippets. `mcp__community__linuxdo_topic` sends only the canonical topic URL to Exa and returns an indexed snapshot with available replies, not a live or complete thread. `mcp__community__linuxdo_topics` is for live latest/hot lists only; Linux.do may block anonymous feeds. The MCP handshake does not verify upstream access. Xiaoheihe may require login for game search. Do not import cookies or launch the upstream account servers.

## Verification

Run `node --test test/parallel-*.test.mjs test/public-web-policy.test.mjs test/tool-policy.test.cjs` from the repository root for offline checks. `node test/verify-web-search.mjs` checks installed provider IDs in a temporary `DSH_HOME`; add `--live` for public sample searches and an HTTP read of example.com.
`node test/verify-web-search.mjs --platforms` and `node test/verify-community.mjs --live` send public sample queries to external services. Keep logs and results local.

## Permissions and privacy

The default CLI uses local inference. Desktop users can choose external providers. Public search queries and visited URLs go to external services even with a local model. The document MCP performs local conversion. Do not give the agent secrets or put confidential files in a browser-enabled workspace.

DSH shell confinement on Windows is experimental and partial. Native reads are not globally confined. MCP servers and plugin code run with the user's process privileges, outside that shell boundary. Browser file guards and document path checks reduce accidental access but are not a VM/container. Approval instructions in the persona/skills are model guidance, not a technical enforcement layer. The headless `--approval-policy never` setting rejects escalation requests; it is not a confirmation UI for each browser click or file write. Do not run this setup as administrator or use it to process hostile documents in a sensitive environment.
