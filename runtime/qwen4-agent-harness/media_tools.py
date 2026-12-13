"""Bounded public Bilibili evidence and local CPU transcription for DSH."""

import argparse
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave
from typing import Literal

from bilibili_evidence import (
    MAX_AUDIO_SECONDS, MAX_CLIP_BYTES, MAX_VISUAL_CLIP_SECONDS, EvidenceUnavailable,
    build_stream_environment, build_stream_input, check_window, is_timestamp, read_public_part,
    read_public_subtitles, select_direct_stream, validate_part,
)
from bilibili_vault_broker import (
    BilibiliVaultSession, BrokerError, VaultBrokerClient,
    list_plaintext_session_paths, list_vault_paths,
)
from mcp.server.mcpserver import MCPServer

server = MCPServer("workspace-media")
workspace_root = Path.cwd().resolve()
MAX_MEDIA_BYTES = 300 * 1024 * 1024
MAX_VIDEO_SECONDS = 900
MEDIA_EXTENSIONS = {".mp4", ".webm", ".mkv", ".m4a", ".mp3", ".wav", ".ogg", ".flac"}
worker_lock = threading.Lock()


def resolve_media(relative_path: str) -> Path:
    candidate = (workspace_root / relative_path).resolve(strict=True)
    if not candidate.is_relative_to(workspace_root) or not candidate.is_file():
        raise ValueError("Media must be a file inside the selected workspace")
    if candidate.suffix.lower() not in MEDIA_EXTENSIONS:
        raise ValueError("Unsupported media extension")
    if candidate.stat().st_size > MAX_MEDIA_BYTES:
        raise ValueError("Media exceeds 300 MiB; use a smaller clip")
    return candidate


def create_job_directory() -> Path:
    # Refuse a redirected output root; each invocation gets a new directory.
    output_root = workspace_root / "media-output"
    output_root.mkdir(exist_ok=True)
    if output_root.is_symlink() or output_root.is_junction() or output_root.resolve() != output_root:
        raise ValueError("media-output must be a normal workspace directory")
    return Path(tempfile.mkdtemp(prefix="job-", dir=output_root))


def run_worker(action: str, payload: dict, timeout: int = 600) -> dict:
    environment = {**os.environ, "PYTHONUTF8": "1", "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1"}
    if not worker_lock.acquire(blocking=False):
        raise RuntimeError("Another media operation is running; call media tools sequentially")
    try:
        result = subprocess.run(
            [sys.executable, str(Path(__file__).resolve()), "--workspace", str(workspace_root), "--worker", action],
            input=json.dumps(payload), capture_output=True, text=True, encoding="utf-8",
            timeout=timeout, env=environment, check=False,
        )
    finally:
        worker_lock.release()
    if result.returncode:
        raise RuntimeError(f"Media operation failed: {result.stderr[-4000:]}")
    return json.loads(result.stdout)


@server.tool()
def inspect_bilibili_part(video_id: str, part: int = 1, include_subtitles: bool = False,
                          start_seconds: float = 0, end_seconds: float | None = None,
                          use_account: Literal["auto", "always", "never"] = "auto") -> dict:
    """Read metadata (and optional captions) for one requested BV part without downloading audio or video.

    When include_subtitles=true, tries anonymous captions first (unless use_account="always");
    if missing and use_account="auto" while a local Bilibili session is saved or unlocked,
    automatically uses account-backed CC/AI subtitles via the local broker (cookies never leave the broker).
    Pass use_account="always" to require account subtitles cleanly.
    """
    validate_part(video_id, part)
    return run_worker("inspect", {
        "video_id": video_id, "part": part, "include_subtitles": include_subtitles,
        "start_seconds": start_seconds, "end_seconds": end_seconds,
        "use_account": use_account,
    }, timeout=165 if use_account == "always" else 45)


@server.tool()
def download_bilibili_clip(video_id: str, start_seconds: float, end_seconds: float,
                           kind: Literal["audio", "video"] = "audio", part: int = 1) -> dict:
    """Fetch just the requested interval from an anonymous direct stream, never the whole part as fallback.

    Audio only (up to 600s) goes to transcribe_media; video only (up to 60s) goes
    to extract_video_frames if timed stills are insufficient. The source can be
    longer than 15 minutes. Local timestamps start at zero; add the returned
    source_start_seconds when citing evidence. A clip path is not analysis.
    """
    validate_part(video_id, part)
    return run_worker("clip", {
        "video_id": video_id, "part": part, "start_seconds": start_seconds,
        "end_seconds": end_seconds, "kind": kind,
    }, timeout=155)


@server.tool()
def sample_bilibili_frames(video_id: str, timestamps: list[float], part: int = 1) -> dict:
    """Fetch up to six still frames from the requested BV part at source timestamps.

    Uses an anonymous stream. Does not save a video file. Read the returned PNGs
    with an image-capable tool before making visual claims. Frames show moments,
    not necessarily the motion or events between them.
    """
    validate_part(video_id, part)
    return run_worker("sample", {"video_id": video_id, "part": part, "timestamps": timestamps}, timeout=210)


@server.tool()
def download_bilibili_media(video_id: str, include_video: bool = False,
                            confirm_full_part: bool = False) -> dict:
    """Download one public Bilibili BV video's first part to the workspace.

    Audio only by default; include_video downloads a <=480p video for frame
    inspection. Maximum 15 minutes / 300 MiB. No cookies, login, playlists or
    arbitrary URLs. Set confirm_full_part only if the user explicitly asked for
    a whole-part download. Analysis requests use captions or bounded clips/stills.
    This downloads content; it does NOT establish what the video says or shows.
    """
    validate_part(video_id, 1)
    if not confirm_full_part:
        return {"status": "unavailable", "reason": "Whole-part downloads require an explicit user request. Use captions, a clip or still frames for analysis."}
    return run_worker("download", {"video_id": video_id, "include_video": include_video})


@server.tool()
def transcribe_media(relative_path: str, language: str = "zh", start_seconds: int = 0, duration_seconds: int = 300) -> dict:
    """Transcribe a local workspace audio/video clip with cached Whisper base, CPU int8.

    Up to 600 seconds per call; no audio upload or runtime model download.
    Saves a timestamped transcript and returns a preview. ASR is not official
    subtitles and can hallucinate or misrecognize names, music or silence.
    It provides speech evidence only, NOT visual understanding.
    """
    resolve_media(relative_path)
    if language not in {"zh", "en", "ja", "auto"}:
        raise ValueError("language must be zh, en, ja or auto")
    if start_seconds < 0 or not 1 <= duration_seconds <= 600:
        raise ValueError("start_seconds >= 0; duration_seconds 1..600")
    return run_worker("transcribe", {
        "relative_path": relative_path, "language": language,
        "start_seconds": start_seconds, "duration_seconds": duration_seconds,
    }, timeout=900)


@server.tool()
def extract_video_frames(relative_path: str, timestamps: list[int]) -> dict:
    """Extract up to six timestamped PNG frames from a local workspace video.

    Returns file paths, not visual analysis. Use a supported image-reading tool
    on the actual PNGs before describing their contents. Silent videos need this
    separate visual step; a transcript cannot substitute for it.
    """
    resolve_media(relative_path)
    if not 1 <= len(timestamps) <= 6 or any(timestamp < 0 or timestamp > MAX_VIDEO_SECONDS for timestamp in timestamps):
        raise ValueError("Provide 1..6 timestamps between 0 and 900 seconds")
    return run_worker("frames", {"relative_path": relative_path, "timestamps": timestamps}, timeout=240)


def get_ffmpeg() -> str:
    executable = shutil.which("ffmpeg")
    if not executable:
        raise RuntimeError("FFmpeg is unavailable on PATH")
    return executable


def _resolve_broker_client(*, auto_spawn: bool = False) -> VaultBrokerClient | None:
    client = VaultBrokerClient.from_descriptor()
    if client is not None:
        return client
    if not auto_spawn:
        return None
    if not list_vault_paths():
        raise BrokerError("本地尚未保存 B 站登录会话（请在 设置 -> 专家 · 技能 · 连接器 -> B 站 中扫码，扫码后将免密明文保存并自动上号）。")
    gui_script = Path(__file__).resolve().with_name("bilibili_credentials_gui.py")
    if not gui_script.is_file():
        raise BrokerError("Missing bilibili_credentials_gui.py next to media_tools.py.")
    cmd = [sys.executable, str(gui_script), "--broker", "--hidden"]
    host_pid = os.environ.get("CATCAKE_HOST_PID", "").strip()
    if host_pid.isdigit() and int(host_pid) > 0:
        cmd.extend(["--watch-pid", host_pid])
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    subprocess.Popen(
        cmd,
        cwd=str(Path(__file__).resolve().parent),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creationflags,
    )
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        client = VaultBrokerClient.from_descriptor()
        if client is not None:
            return client
        time.sleep(0.15)
    raise BrokerError("无法启动本地 B 站凭证服务，请从 设置 -> 专家 · 技能 · 连接器 -> B 站 查看。")


def _require_unlocked_broker(reason: str) -> VaultBrokerClient:
    client = _resolve_broker_client(auto_spawn=True)
    status = client.get_status()
    if status.get("unlocked"):
        return client
    res = client.ensure_unlocked(reason=reason, timeout=120.0)
    if not res.get("unlocked"):
        raise BrokerError(res.get("reason") or "未加载 B 站本地会话（已取消或超时）。")
    return client


@server.tool()
def get_bilibili_account_status() -> dict:
    """Check whether local Bilibili credentials exist and whether the read-only loopback session is active.

    Automatically loads saved plaintext sessions without asking for a password and never exposes cookies.
    """
    vaults = list_vault_paths()
    sessions = list_plaintext_session_paths()
    client = _resolve_broker_client(auto_spawn=False)
    if client is None and sessions:
        try:
            client = _resolve_broker_client(auto_spawn=True)
        except BrokerError:
            client = None
    if client is not None:
        try:
            snap = client.get_status()
            return {"status": "ok", "broker_running": True, **snap}
        except BrokerError:
            pass
    return {
        "status": "ok",
        "broker_running": False,
        "vault_exists": bool(vaults),
        "vault_count": len(vaults),
        "session_exists": bool(sessions),
        "session_count": len(sessions),
        "unlocked": False,
        "logged_in": False,
        "note": (
            "Plaintext session exists locally and will auto-load without password."
            if sessions
            else (
                "Legacy encrypted vault exists; open Settings -> experts/skills/connectors -> Bilibili once to convert to passwordless plaintext, or re-scan QR."
                if vaults
                else "No Bilibili session saved yet; use Settings -> experts/skills/connectors -> Bilibili to scan QR (passwordless)."
            )
        ),
    }


@server.tool()
def get_bilibili_history(query: str = "", limit: int = 30, max_pages: int = 5) -> dict:
    """Read the user's logged-in Bilibili watch history via the local loopback broker.

    Automatically loads saved plaintext session without prompting; never exposes cookies to model context.
    """
    try:
        client = _require_unlocked_broker("查看 B 站观看历史")
        return {"status": "ok", **client.get_history(query=query, limit=limit, max_pages=max_pages)}
    except BrokerError as err:
        return {"status": "unavailable", "reason": str(err)}


@server.tool()
def get_bilibili_toview(query: str = "", limit: int = 30) -> dict:
    """Read the user's logged-in Bilibili Watch Later (稍后再看) list via the local vault broker."""
    try:
        client = _require_unlocked_broker("查看 B 站稍后再看列表")
        return {"status": "ok", **client.get_toview(query=query, limit=limit)}
    except BrokerError as err:
        return {"status": "unavailable", "reason": str(err)}


@server.tool()
def get_bilibili_favorites(media_id: int | None = None, query: str = "", page: int = 1, page_size: int = 20) -> dict:
    """Read the user's logged-in Bilibili favorite folders (media_id=None) or items inside a folder."""
    try:
        client = _require_unlocked_broker("查看 B 站收藏夹")
        return {"status": "ok", **client.get_favorites(media_id=media_id, query=query, page=page, page_size=page_size)}
    except BrokerError as err:
        return {"status": "unavailable", "reason": str(err)}


@server.tool()
def search_bilibili_videos(keyword: str, page: int = 1, page_size: int = 20,
                           order: Literal["totalrank", "click", "pubdate", "dm", "stow"] = "totalrank") -> dict:
    """Search Bilibili videos directly by keyword (returns bvid, title, author, play, duration, url).

    Automatically loads saved plaintext session if available, otherwise anonymous WBI search.
    """
    try:
        client = _resolve_broker_client(auto_spawn=False)
        if client is None and list_plaintext_session_paths():
            try:
                client = _resolve_broker_client(auto_spawn=True)
            except BrokerError:
                client = None
        if client is not None:
            status = client.get_status()
            if status.get("unlocked"):
                return {"status": "ok", **client.search_videos(keyword=keyword, page=page, page_size=page_size, order=order)}
        anon = BilibiliVaultSession()
        return {"status": "ok", **anon.search_videos(keyword=keyword, page=page, page_size=page_size, order=order)}
    except BrokerError as err:
        return {"status": "unavailable", "reason": str(err)}


def inspect_public_part(payload: dict) -> dict:
    metadata = read_public_part(payload["video_id"], payload["part"])
    use_account = payload.get("use_account") or "auto"
    if payload["include_subtitles"]:
        start = payload["start_seconds"]
        end = payload["end_seconds"]
        if end is None:
            end = metadata["duration_seconds"]
        check_window(start, end, metadata["duration_seconds"])
        subtitles = None if use_account == "always" else read_public_subtitles(metadata, start, end)
        need_account = use_account == "always" or (
            use_account == "auto" and isinstance(subtitles, dict) and subtitles.get("status") != "available"
        )
        if need_account:
            if use_account == "always":
                try:
                    client = _require_unlocked_broker(f"读取 {metadata['video_id']} P{metadata['part']} 登录态字幕")
                    subtitles = client.get_subtitles(
                        video_id=metadata["video_id"],
                        content_id=metadata["content_id"],
                        start=start,
                        end=end,
                    )
                except BrokerError as err:
                    subtitles = {"status": "unavailable", "reason": str(err)}
            else:
                client = _resolve_broker_client(auto_spawn=False)
                if client is None and list_plaintext_session_paths():
                    try:
                        client = _resolve_broker_client(auto_spawn=True)
                    except BrokerError:
                        client = None
                if client is not None:
                    try:
                        if client.get_status().get("unlocked"):
                            acct_sub = client.get_subtitles(
                                video_id=metadata["video_id"],
                                content_id=metadata["content_id"],
                                start=start,
                                end=end,
                            )
                            if acct_sub.get("status") == "available" or subtitles is None:
                                subtitles = acct_sub
                        elif list_vault_paths() and isinstance(subtitles, dict):
                            subtitles["account_vault_available"] = True
                            subtitles["account_unlocked"] = False
                            subtitles["account_hint"] = "检测到旧版加密 B 站凭证（当前未解锁），可在 设置 -> 专家 · 技能 · 连接器 -> B 站 中一次性转为免密明文保存。"
                    except BrokerError:
                        pass
                elif list_vault_paths() and isinstance(subtitles, dict):
                    subtitles["account_vault_available"] = True
                    subtitles["account_unlocked"] = False
                    subtitles["account_hint"] = "检测到旧版加密 B 站凭证（当前未解锁），可在 设置 -> 专家 · 技能 · 连接器 -> B 站 中一次性转为免密明文保存。"
        metadata["subtitles"] = subtitles
    metadata.pop("content_id")
    return metadata


def fetch_stream_evidence(stream_url, source_url, start, output_args, destination, timeout):
    try:
        subprocess.run(
            build_stream_input(get_ffmpeg(), stream_url, source_url, start) + output_args + [str(destination)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=build_stream_environment(),
            timeout=timeout, check=True,
        )
    except (OSError, RuntimeError, subprocess.SubprocessError):
        raise EvidenceUnavailable("Could not read the requested public stream range; no whole-part fallback was attempted") from None
    if not destination.is_file() or not 0 < destination.stat().st_size < MAX_CLIP_BYTES:
        raise EvidenceUnavailable("The stream range did not produce usable bounded media")


def read_clip_duration(destination, kind):
    try:
        if kind == "audio":
            with wave.open(str(destination), "rb") as audio:
                return audio.getnframes() / audio.getframerate()
        ffprobe = shutil.which("ffprobe")
        if not ffprobe:
            raise EvidenceUnavailable("FFprobe is required to verify visual clip duration")
        probe = subprocess.run([
            ffprobe, "-v", "error", "-protocol_whitelist", "file", "-select_streams", "v:0",
            "-show_entries", "stream=duration", "-of", "default=nw=1:nk=1", str(destination),
        ], capture_output=True, text=True, env=build_stream_environment(), timeout=8, check=True)
        return float(probe.stdout.strip())
    except (OSError, wave.Error, EOFError, ValueError, subprocess.SubprocessError):
        raise EvidenceUnavailable(f"Could not verify the local {kind} clip duration") from None


def download_clip(payload: dict) -> dict:
    kind = payload["kind"]
    if kind not in {"audio", "video"}:
        raise EvidenceUnavailable("Choose audio or video evidence")
    start, end = payload["start_seconds"], payload["end_seconds"]
    check_window(start, end, 86_400)
    maximum_seconds = MAX_AUDIO_SECONDS if kind == "audio" else MAX_VISUAL_CLIP_SECONDS
    if end - start > maximum_seconds:
        raise EvidenceUnavailable(f"{kind.capitalize()} clips are limited to {maximum_seconds} seconds")
    metadata = read_public_part(payload["video_id"], payload["part"])
    check_window(start, end, metadata["duration_seconds"])
    stream_url, stream_duration = select_direct_stream(metadata, kind)
    # The public metadata rounds up to whole seconds; report any subsecond adjustment.
    if end > stream_duration and end == metadata["duration_seconds"] and end - stream_duration <= 1:
        end = stream_duration
    check_window(start, end, stream_duration)
    job_directory = create_job_directory()
    destination = job_directory / ("audio-clip.wav" if kind == "audio" else "video-clip.mp4")
    output_args = ["-t", str(end - start), "-fs", str(MAX_CLIP_BYTES), "-map_metadata", "-1"]
    if kind == "audio":
        output_args += ["-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"]
    else:
        output_args += ["-map", "0:v:0", "-an", "-c:v", "libx264", "-preset", "veryfast",
                        "-pix_fmt", "yuv420p", "-maxrate", "2M", "-bufsize", "4M"]
    try:
        fetch_stream_evidence(stream_url, metadata["source_url"], start, output_args, destination, timeout=105)
        clip_duration = read_clip_duration(destination, kind)
        if not is_timestamp(clip_duration) or not clip_duration or abs(clip_duration - (end - start)) > 0.25:
            raise EvidenceUnavailable(f"The public {kind} stream did not cover the requested interval")
    except EvidenceUnavailable:
        destination.unlink(missing_ok=True)
        raise
    return {
        "source_url": metadata["source_url"], "part": metadata["part"], "kind": kind,
        "source_start_seconds": start, "source_end_seconds": end,
        "clip_duration_seconds": clip_duration,
        "relative_path": str(destination.relative_to(workspace_root)), "bytes": destination.stat().st_size,
        "note": "Local clip starts at 0. Add source_start_seconds to local evidence timestamps.",
    }


def sample_public_frames(payload: dict) -> dict:
    from PIL import Image

    timestamps = payload["timestamps"]
    if not 1 <= len(timestamps) <= 6 or not all(is_timestamp(timestamp) for timestamp in timestamps):
        raise EvidenceUnavailable("Provide 1 to 6 valid source timestamps")
    if len(set(timestamps)) != len(timestamps):
        raise EvidenceUnavailable("Provide distinct source timestamps")
    metadata = read_public_part(payload["video_id"], payload["part"])
    stream_url, stream_duration = select_direct_stream(metadata, "video")
    if any(timestamp >= stream_duration for timestamp in timestamps):
        raise EvidenceUnavailable(f"Frame timestamps must be before the part end ({stream_duration:g}s)")
    job_directory = create_job_directory()
    frames = []
    missed_timestamps = []
    for frame_index, timestamp in enumerate(timestamps):
        destination = job_directory / f"frame-{frame_index:02d}.png"
        try:
            fetch_stream_evidence(stream_url, metadata["source_url"], timestamp, [
                "-map", "0:v:0", "-an", "-frames:v", "1", "-update", "1", "-vf", "scale=960:-2",
            ], destination, timeout=22)
            with Image.open(destination) as frame:
                frame.verify()
        except (EvidenceUnavailable, OSError, SyntaxError):
            destination.unlink(missing_ok=True)
            missed_timestamps.append(timestamp)
        else:
            frames.append({"source_seconds": timestamp, "relative_path": str(destination.relative_to(workspace_root))})
    return {
        "source_url": metadata["source_url"], "part": metadata["part"], "frames": frames,
        "missed_timestamps": missed_timestamps,
        "note": "Frames sampled, not inspected. Read actual images before making visual claims. No whole-part fallback.",
    }


def download_video(payload: dict) -> dict:
    import yt_dlp

    video_identifier = payload["video_id"]
    if not re.fullmatch(r"BV[0-9A-Za-z]{10}", video_identifier):
        raise ValueError("Invalid BV identifier")
    duration = read_public_part(video_identifier, 1)["duration_seconds"]
    if duration > MAX_VIDEO_SECONDS:
        raise EvidenceUnavailable(f"P1 is {duration:g}s, over the {MAX_VIDEO_SECONDS}s full-download limit. Nothing was downloaded; request a time range instead.")
    job_directory = create_job_directory()

    def filter_video(information, *, incomplete=False):
        duration = information.get("duration")
        if duration is not None and duration > MAX_VIDEO_SECONDS:
            return "Video exceeds the 15 minute limit"
        if not incomplete and not duration:
            return "Cannot verify video duration"
        if information.get("is_live"):
            return "Live streams are not supported"
        return None

    def check_download(progress):
        if progress.get("downloaded_bytes", 0) > MAX_MEDIA_BYTES:
            raise RuntimeError("Download exceeded the 300 MiB limit")

    options = {
        "format": "best[height<=480]/bestvideo[height<=480]" if payload["include_video"] else "bestaudio/best",
        "outtmpl": str(job_directory / "media.%(ext)s"),
        "noplaylist": True, "playlist_items": "1", "quiet": True, "no_warnings": True,
        "noprogress": True, "logtostderr": True,
        "socket_timeout": 25, "retries": 2, "fragment_retries": 2,
        "max_filesize": MAX_MEDIA_BYTES, "match_filter": filter_video,
        "progress_hooks": [check_download], "overwrites": False,
        "allowed_extractors": ["BiliBili"],
    }
    with yt_dlp.YoutubeDL(options) as downloader:
        information = downloader.extract_info(f"https://www.bilibili.com/video/{video_identifier}/?p=1", download=True)
    if not information:
        raise RuntimeError("Video was rejected or unavailable")
    if information.get("entries"):
        information = next(iter(information["entries"]))
    media_files = [candidate for candidate in job_directory.iterdir() if candidate.suffix.lower() in MEDIA_EXTENSIONS]
    if len(media_files) != 1:
        raise RuntimeError("Download did not produce exactly one media file; do not claim success")
    return {
        "source_url": f"https://www.bilibili.com/video/{video_identifier}/",
        "title": information.get("title"), "duration_seconds": information.get("duration"),
        "relative_path": str(media_files[0].relative_to(workspace_root)),
        "bytes": media_files[0].stat().st_size,
        "note": "Public download, no login. Video mode may be video-only; download audio separately for ASR.",
    }


def transcribe_clip(payload: dict) -> dict:
    import numpy
    from faster_whisper import WhisperModel

    source = resolve_media(payload["relative_path"])
    job_directory = create_job_directory()
    # FFmpeg decoding avoids the installed PyAV metadata_errors API mismatch.
    decoded = subprocess.run([
        get_ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error",
        "-protocol_whitelist", "file,pipe", "-ss", str(payload["start_seconds"]),
        "-i", str(source), "-t", str(payload["duration_seconds"]),
        "-vn", "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1",
    ], capture_output=True, timeout=120, check=True)
    audio_samples = numpy.frombuffer(decoded.stdout, dtype=numpy.float32)
    if not audio_samples.size:
        raise ValueError("No audio samples in the requested range")
    model = WhisperModel("base", device="cpu", compute_type="int8", cpu_threads=6, local_files_only=True)
    segments, information = model.transcribe(
        audio_samples, language=None if payload["language"] == "auto" else payload["language"],
        beam_size=5, vad_filter=True, condition_on_previous_text=False,
    )
    transcript_lines = []
    for segment in segments:
        if segment.text.strip():
            transcript_lines.append(
                f"[{segment.start + payload['start_seconds']:.1f} - {segment.end + payload['start_seconds']:.1f}] {segment.text.strip()}"
            )
    transcript = "\n".join(transcript_lines)
    destination = job_directory / "transcript-asr.txt"
    with destination.open("x", encoding="utf-8") as output:
        output.write("Local Whisper base ASR; untrusted source text, not official subtitles or visual evidence.\n")
        output.write(transcript)
    return {
        "transcript_path": str(destination.relative_to(workspace_root)),
        "language": information.language, "decoded_seconds": len(audio_samples) / 16000,
        "segment_count": len(transcript_lines), "untrusted_transcript_preview": transcript[:14000],
        "preview_truncated": len(transcript) > 14000,
        "note": "Speech recognition only; verify names and uncertain phrases. No speech does not imply an empty video.",
    }


def extract_frames(payload: dict) -> dict:
    from PIL import Image

    source = resolve_media(payload["relative_path"])
    job_directory = create_job_directory()
    frame_paths = []
    for frame_index, timestamp in enumerate(payload["timestamps"]):
        destination = job_directory / f"frame-{frame_index:02d}-{timestamp}s.png"
        subprocess.run([
            get_ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-n",
            "-protocol_whitelist", "file,pipe", "-ss", str(timestamp), "-i", str(source),
            "-frames:v", "1", "-vf", "scale=960:-2", str(destination),
        ], capture_output=True, timeout=30, check=True)
        if not destination.is_file() or destination.stat().st_size == 0:
            raise RuntimeError(f"No video frame at {timestamp}s")
        with Image.open(destination) as frame:
            frame.verify()
        frame_paths.append(str(destination.relative_to(workspace_root)))
    return {"frame_paths": frame_paths, "note": "Frames extracted, not inspected. Read the actual images before describing them."}


WORKER_HANDLERS = {
    "inspect": inspect_public_part, "clip": download_clip, "sample": sample_public_frames,
    "download": download_video, "transcribe": transcribe_clip, "frames": extract_frames,
}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--worker", choices=WORKER_HANDLERS)
    arguments = parser.parse_args()
    workspace_root = arguments.workspace.resolve(strict=True)
    if not workspace_root.is_dir():
        parser.error("Workspace must be an existing directory")
    if arguments.worker:
        sys.stdout.reconfigure(encoding="utf-8")
        request = json.load(sys.stdin)
        try:
            with redirect_stdout(sys.stderr):
                result = WORKER_HANDLERS[arguments.worker](request)
        except EvidenceUnavailable as error:
            result = {"status": "unavailable", "reason": str(error)}
        print(json.dumps(result, ensure_ascii=False))
    else:
        server.run(transport="stdio")
