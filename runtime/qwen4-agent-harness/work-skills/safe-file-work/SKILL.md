---
name: safe-file-work
description: Organizes workspace files, previews bulk renames and prepares reproducible scripts safely. Use for file cleanup, batch processing, code work and desktop work involving local files.
---
# Safe file work

- Work inside the selected workspace. Use native read/search/edit/write tools and sandboxed pwsh, not browser JavaScript as an alternate shell.
- For bulk rename, move, cleanup or deletion: list intended source and destination paths first, produce a dry-run manifest, and wait for explicit user approval before mutations.
- Never touch credentials, browser profiles, SSH keys, system directories, registry, permissions, startup tasks or unrelated running processes.
- Preserve originals. Do not overwrite existing outputs without asking. Reject unexpected junctions/symlinks and path traversal in generated scripts.
- Use exact paths and structured arguments. Avoid broad recursive delete commands, destructive Git commands, or downloading and immediately executing scripts.
- Validate created code or artifacts with focused checks. Tool completion does not imply the enclosed shell command succeeded: inspect output and exit status.
- When a task needs another project directory, ask the user to relaunch with `--workspace` pointing to that directory. Do not silently expand the work area.
