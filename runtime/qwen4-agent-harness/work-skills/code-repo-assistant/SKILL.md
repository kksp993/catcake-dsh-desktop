---
name: code-repo-assistant
description: Navigates local codebases, inspects GitHub repos/issues/code via connected tools, and verifies edits with focused tests.
---
# Codebase & Repository Engineering

1. Locate target symbols and call sites with fast workspace search before reading bounded line ranges.
2. When GitHub is connected or `gh` is authenticated, query upstream repositories, issues, and code references directly instead of guessing APIs from memory.
3. Keep edits minimal, preserve existing comments and public contracts, and avoid duplicating logic across helpers.
4. Run the project's unit or integration tests after the final edit and report exact observed pass/fail outputs.
