---
name: multi-source-briefing
description: Cross-checks topics across connected community, academic, and web search connectors to produce cited briefings.
---
# Multi-Source Cross-Verification Briefing

1. Query independent sources in parallel: combine public web search (`web_search` / configured AI search keys) with vertical sources (GitHub, arXiv/OpenAlex, Bilibili, Zhihu, Xiaohongshu, Hacker News) based on topic fit.
   - For recent Chinese hands-on reports, compare Xiaohongshu and Bilibili; look for detailed counterarguments on Zhihu. Check dates and versions, not just popularity.
   - For Linux.do (L站) discussions, use `mcp__community__linuxdo_search` with public keywords, then `mcp__community__linuxdo_topic` with a returned `topic_id`. Distinguish Exa snapshots (possibly incomplete), replies and search snippets. Fall back to `site:linux.do` if unavailable. Use `mcp__community__linuxdo_topics` only for explicit latest or hot lists.
   - For games and hardware use `mcp__community__xiaoheihe_search` (default: posts) then `mcp__community__xiaoheihe_post` with a returned post ID. If blocked, login-only or empty, try `site:xiaoheihe.cn` or independent sources. Never request credentials.
2. Open primary links (`web_fetch` / `read.fetch`) rather than relying solely on short snippets.
3. Reconcile dates, metrics, and conflicting claims across sources; explicitly mark unavailable or unverified sources.
4. Deliver a concise conclusion-first briefing with clickable primary citations.
