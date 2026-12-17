---
name: web-access-browser
description: Reads JS-rendered pages, interactive docs, and exports clean web snapshots or PDFs using the isolated browser MCP.
---
# Isolated Web Access & Browser Extraction

1. Use `web_fetch` for static public articles, READMEs, and documentation. Use `advance_fetch` for structured extraction. After a timeout, do not repeat the same reader and URL with different output limits.
2. When a page relies on client-side rendering, infinite scroll, or interactive tabs, switch to `mcp__browser__browser_navigate` and snapshot/evaluate the rendered DOM.
3. Keep browser work inside public or explicitly approved pages; the isolated Edge session has no personal cookies and discards state after the task.
4. On a security check or access denial, stop waiting. Look for other public sources with `web_search`, `platform_search` or an available community tool. Never send private URLs, credentials, or conversation history as search terms.
5. Cite exact visited URLs and distinguish visible page text, indexed snippets, and inferred conclusions. Report if the original page could not be verified.
