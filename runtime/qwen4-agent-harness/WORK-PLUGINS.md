# DSH work extensions

## Start

- `dsh.cmd`: work extensions enabled.
- `dsh.cmd --basic`: original minimal tools, no work-extension patch.
- `dsh.cmd --read-only`: search, text fetch and read-only document tools; browser MCP disabled.
- `dsh.cmd --workspace "C:\some\project"`: select an existing work directory.
- `/new`: new model session. `/session`: show resumable session ID. `/exit`: quit.

## Enabled capabilities

1. `parallel-web-search.mjs` batches public queries (default 8) through Web Search Pro (Bing and DuckDuckGo) and the anonymous Exa MCP index (`exa-public`). SearXNG is optional: verify nonempty JSON results, configure Pro's `searxngUrl` and `engines`, then include `searxng` in `parallel-web-search.engines`. Union's disabled list is separate. `web_search` waits up to 8 seconds, allowing 1.5 seconds after a strong lexical match per query. It merges HTTP(S) sources by URL ignoring fragments, ranks by query overlap, provider rank and cross-engine agreement, then interleaves queries. Engine counts are before cross-engine deduplication; a hit is not proof of relevance. `parallel-union-search.mjs` adapts `dsh-union-search` 0.41.3 so `multi_search`, `advanced_search`, `platform_search` and `video_search` can overlap with `web_search` in the same model step. A transport ignoring cancellation still occupies its pool slot until it settles.
2. Official `dsh-tool-web` and HTTP fetch provider: anonymous URL retrieval with source URLs. Raw README URLs work better than large GitHub HTML pages. This provider can reach private/loopback addresses; it is not a network-isolation boundary.
3. Microsoft `@playwright/mcp` 0.0.86: isolated, headless Edge; page reading, navigation, interactions and PDF capability. No extension connection, personal profile, saved authentication or clipboard permission. Service workers and page-defined WebMCP tools disabled. Browser state is discarded when the one-task headless process exits, even when the DSH conversation is resumed.
4. Local document MCP: read_document and inspect_spreadsheet, using MarkItDown 0.1.10 and openpyxl. Restricted to resolved files in the selected workspace, 50 MiB compressed file cap and 200 MiB Office archive expansion cap. No remote URI conversion or cloud OCR. This is a small local integration, not a separately published Microsoft MCP server.
5. Local Office runtime: python-docx, openpyxl, python-pptx, pypdf and Pillow. Generates documents through DSH's existing sandboxed shell and file tools. Dependency pins are in requirements-work.txt; the environment is .venv-work.
6. Official skill discovery/load: limited to work-skills, not all personal Cursor/Codex skills. See the [skill directory](work-skills) for all ten bundled skills.
7. Local work-environment plugin: registers DSH_WORK_PYTHON with DSH's managed shell environment. Simply inheriting this variable does not work because DSH rebuilds its DSH_* namespace.
8. Existing native file read/write/edit, shell, todo tracking, session persistence and context handling remain available. They are existing DSH capabilities, not newly installed third-party plugins.

## Public search routes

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

Run `node --test test/parallel-*.test.mjs` from the repository root for offline checks.
`node test/verify-web-search.mjs --platforms` and `node test/verify-community.mjs --live` send public sample queries to external services. Keep logs and results local.

## Permissions and privacy

The default CLI uses local inference. Desktop users can choose external providers. Public search queries and visited URLs go to external services even with a local model. The document MCP performs local conversion. Do not give the agent secrets or put confidential files in a browser-enabled workspace.

DSH shell confinement on Windows is experimental and partial. Native reads are not globally confined. MCP servers and plugin code run with the user's process privileges, outside that shell boundary. Browser file guards and document path checks reduce accidental access but are not a VM/container. Approval instructions in the persona/skills are model guidance, not a technical enforcement layer. The headless `--approval-policy never` setting rejects escalation requests; it is not a confirmation UI for each browser click or file write. Do not run this setup as administrator or use it to process hostile documents in a sensitive environment.
