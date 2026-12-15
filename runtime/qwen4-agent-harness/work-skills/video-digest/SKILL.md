---
name: video-digest
description: Understand shared Bilibili links, local videos, jokes, fan characters and corrections, or produce a timestamped video summary.
---
# Video Digest & Evidence Workflow

1. For Bilibili BV links/IDs, start with `mcp__media__inspect_bilibili_part` (`include_subtitles: true`) to read metadata and CC/AI subtitles without downloading whole videos.
2. If subtitles are missing or incomplete, fetch a bounded audio interval with `mcp__media__download_bilibili_clip` (`kind: "audio"`) and run `mcp__media__transcribe_media`.
3. For visual content, slides, UI demos, or silent videos, sample targeted frames via `mcp__media__sample_bilibili_frames` or `mcp__media__extract_video_frames` and inspect the actual PNG files with image reading tools.
4. Keep source timestamps and clearly separate spoken transcript facts from visual frame observations.
5. For a joke or parody, check the setup, the speaker and the reaction around the punchline. Inspect adjacent frames if the speaker changes. Treat automatic subtitles, audience comments and guesses from appearance as clues, not ground truth. Do not claim to have heard audio based on subtitles.
6. If an unfamiliar character or reference affects the interpretation, use public keywords only, respecting source restrictions. Search the credited creator + series, and separately an alias + distinctive trait, in one batch. Prefer the creator's reference over fan conventions and distinguish both from official product lore. Match the evidence back to this scene. If it conflicts, change one assumption and make one targeted follow-up rather than repeating the same search. Leave any remaining gap explicit.
7. For casual sharing, react briefly to a verified detail and its significance, not the metrics or the investigation. If challenged, revisit the specific mismatch and correct it. Only provide a structured digest, timestamps or tool diagnostics when requested.
