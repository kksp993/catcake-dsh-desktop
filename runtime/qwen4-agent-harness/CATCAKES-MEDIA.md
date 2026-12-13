# CatCakes and media tools - 2026-12-08

## CatCakes desktop pet

Installed the upstream v3.2.1 Windows x64 release for the current user:

- Repository: https://github.com/jinghangyan/StarRail_CatCakesDesktopPet
- Release: https://github.com/jinghangyan/StarRail_CatCakesDesktopPet/releases/tag/v3.2.1
- Installer SHA256 (verified against the GitHub release asset digest):
  `f86ee7db9705ded8daf1ee3056f39a0d728f833bde1f09ea9aca1eb87ad46c92`
- Authenticode: unsigned. A matching digest does not prove software safety.
- Installation: `%LOCALAPPDATA%\Programs\cat-pet-desktop`
- Launch from this project: `powershell.exe -NoProfile -File .\Start-CatCakes.ps1`
- The launcher removes inherited `ELECTRON_RUN_AS_NODE` only for the pet process.
- Right-click the pet / tray icon to select a cake, change size, edit phrases,
  configure sounds, hide the window or quit. Upstream currently advertises 29
  cakes; the earlier video says 27.
- No account, social credentials, administrator elevation, security exclusions
  or startup enablement were configured. Upstream defaults autoLaunch to false.
- This is an independent pet, NOT a DSH status adapter or DSH graphical client.

Verification: installer exit 0; main window handle present; four Electron
processes responding, about 513 MiB combined working set at one observation
(shared pages can be counted more than once). The renderer emitted window-shape
events. Startup also printed `net::ERR_FILE_NOT_FOUND`; the failed resource was
not identified. Full visual/interaction acceptance remains pending user feedback.

Network caveat: upstream index.html loads Supabase JS from jsdelivr even without
an account. Therefore this installation is not network-blocked or strictly
offline, despite no social account being configured. No bundled assets were
modified. No automatic AI/TTS service was connected.

## DSH media tools

The normal work profile now registers `media_tools.py` through stdio MCP using
`.venv-work\Scripts\python.exe`. It does not modify miniconda or use the WinGet
PyInstaller executable that previously failed in the shell sandbox.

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
base model prioritizes light CPU use. No browser-cookie extraction, Bilibili
login, paid content bypass or CAPTCHA bypass is included. Some videos will fail
without login or because of rate limits; report the failure rather than claiming
to have inspected them.
