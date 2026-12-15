---
name: web-access-browser
description: Reads JS-rendered pages, interactive docs, and exports clean web snapshots or PDFs using the isolated browser MCP.
---
# Isolated Web Access & Browser Extraction

1. Try fast HTTP text extraction (`web_call` `read.fetch` or `web_fetch`) first for static articles, READMEs, and documentation.
2. When a page relies on client-side rendering, infinite scroll, or interactive tabs, switch to `mcp__browser__browser_navigate` and snapshot/evaluate the rendered DOM.
3. Keep browser work inside public or explicitly approved pages; the isolated Edge session has no personal cookies and discards state after the task.
4. Cite exact visited URLs and distinguish visible page text from inferred conclusions.
