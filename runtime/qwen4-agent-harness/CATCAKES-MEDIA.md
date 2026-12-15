# CatCakes and media tools

## DSH media tools

The work profile runs `media_tools.py` through stdio MCP using
`.venv-work\Scripts\python.exe`. See [deployment](../../DEPLOYMENT.md#tools)
for FFmpeg and the local speech model. Only process media you may access.

- Default for analysis: use evidence appropriate to the question, only for the
  requested video and range. Do not substitute a different video or infer full
  coverage from a sample. Ask if the scope is ambiguous.
- `inspect_bilibili_part`: public metadata without downloading the media; can
  also read anonymous platform captions for a specified interval when available.
- `download_bilibili_clip`: seeks an anonymous stream to fetch only the needed
  interval. Audio clips max 600 seconds; silent visual clips max 60 seconds at
  up to 480p. Source videos may exceed 15 minutes. Clip timestamps are relative
  to the clip; add the returned source start to cite a time in the video. A
  failed seek does not fall back to a whole-part download.
- `sample_bilibili_frames`: up to six time-specific stills straight from the
  public stream without saving a video file. Open the PNGs to analyze them.
- `download_bilibili_media`: whole-part downloads require an explicit request
  (`confirm_full_part=true`); first part only, max 15 minutes and 300 MiB.
- `transcribe_media(relative_path, language="zh", start_seconds=0,
  duration_seconds=300)`: cached Whisper base, CPU int8, six CPU threads, no
  runtime model download. Max 600 seconds per request. For longer authorized
  clips, use sequential timestamp ranges. The worker exits after each call to
  release model memory.
- `extract_video_frames(relative_path, timestamps)`: up to six PNGs, timestamps
  0..900 seconds. Verifies each PNG. Extracting frames is NOT interpreting them.
- Artifacts: `<selected workspace>\media-output\job-*`; existing files are not
  overwritten and artifacts remain until manually removed.
- `advance_fetch` enabled, with private/loopback address access still disabled.
  No cookies supplied to that tool either.
- `--read-only` disables both browser and media MCP. `--basic` omits work tools.

MCP runs outside DSH shell confinement. The media bridge validates workspace
paths, rejects redirected output roots, limits input sizes/time and accepts no
arbitrary download URLs. These checks are not a complete OS security boundary:
hard links and filesystem races are not eliminated. BV restriction is not a
network firewall; yt-dlp still contacts Bilibili/CDN endpoints.

ASR output is untrusted, imperfect speech evidence, not official CC or visual
understanding. Proper names and music are especially unreliable. The default
base model prioritizes light CPU use. Anonymous requests can fail due to login
requirements or rate limits. Account-specific reads use a separate, optional
[Bilibili session broker](CREDENTIAL-VAULT.md). Its default session file is
plaintext. Logging in does not bypass paid content or platform restrictions.
