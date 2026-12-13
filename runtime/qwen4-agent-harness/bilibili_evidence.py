"""Anonymous Bilibili metadata, captions and byte-range media inputs for DSH."""

import os
from urllib.parse import urlencode, urlsplit

from bilibili_readonly import (
    PLAYER_API, VIDEO_API, VIDEO_ID_PATTERN, ReadOnlyError, get_bilibili_data,
    request_json, select_subtitle,
)


MAX_AUDIO_SECONDS = 600
MAX_VISUAL_CLIP_SECONDS = 60
MAX_CLIP_BYTES = 32 * 1024 * 1024
MAX_PUBLIC_CAPTION_CHARS = 24_000
CDN_DOMAINS = ("bilivideo.com", "bilivideo.cn")


class EvidenceUnavailable(Exception):
    """A user-facing failure without signed CDN URLs or upstream response bodies."""


def validate_part(video_id, part):
    if not VIDEO_ID_PATTERN.fullmatch(video_id) or not 1 <= part <= 9999:
        raise ValueError("Provide a valid BV identifier and a part number from 1 to 9999")


def build_video_url(video_id, part):
    validate_part(video_id, part)
    return f"https://www.bilibili.com/video/{video_id}/?p={part}"


def read_public_part(video_id, part):
    source_url = build_video_url(video_id, part)
    try:
        payload, _headers = request_json(f"{VIDEO_API}?{urlencode({'bvid': video_id})}")
        video = get_bilibili_data(payload)
    except ReadOnlyError as error:
        raise EvidenceUnavailable(f"Public video metadata unavailable: {error}") from None
    if video.get("bvid") != video_id:
        raise EvidenceUnavailable("Metadata did not match the requested BV identifier")
    pages = video.get("pages")
    if not isinstance(pages, list) or part > len(pages) or not isinstance(pages[part - 1], dict):
        raise EvidenceUnavailable(f"The requested part P{part} is not available")
    page = pages[part - 1]
    duration = page.get("duration")
    if not is_timestamp(duration) or duration <= 0:
        raise EvidenceUnavailable("Could not verify the selected part's duration")
    return {
        "video_id": video_id, "source_url": source_url, "part": part, "parts": len(pages),
        "title": video.get("title"), "part_title": page.get("part"),
        "duration_seconds": duration, "content_id": page.get("cid"),
    }


def is_timestamp(value):
    return type(value) in (float, int) and 0 <= value <= 86_400


def check_window(start, end, duration):
    if not is_timestamp(start) or not is_timestamp(end) or start >= end:
        raise EvidenceUnavailable("Provide a nonempty timestamp interval in seconds")
    if end > duration:
        raise EvidenceUnavailable(f"The requested interval exceeds the part duration ({duration:g}s)")


def read_public_subtitles(metadata, start, end):
    content_id = metadata["content_id"]
    if type(content_id) is not int or content_id <= 0:
        raise EvidenceUnavailable("Could not determine the selected part's content ID")
    query = urlencode({"bvid": metadata["video_id"], "cid": content_id})
    try:
        payload, _headers = request_json(f"{PLAYER_API}?{query}")
        player = get_bilibili_data(payload)
        subtitle_info = player.get("subtitle")
        tracks = subtitle_info.get("subtitles") if isinstance(subtitle_info, dict) else None
        if not isinstance(tracks, list) or not tracks:
            return {"status": "no_public_track"}
        # Keep platform tracks distinct from ASR and use only the existing approved subtitle CDNs.
        language, subtitle_url = select_subtitle(player)
        payload, _headers = request_json(subtitle_url)
    except (ReadOnlyError, ValueError) as error:
        return {"status": "unavailable", "reason": str(error) if isinstance(error, ReadOnlyError) else "Invalid subtitle URL"}

    entries = payload.get("body")
    if not isinstance(entries, list):
        return {"status": "unavailable", "reason": "Unexpected subtitle track format"}
    captions = []
    total_chars = 0
    truncated = False
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        caption_start, caption_end, text = entry.get("from"), entry.get("to"), entry.get("content")
        if not (is_timestamp(caption_start) and is_timestamp(caption_end) and isinstance(text, str)):
            continue
        if caption_end <= caption_start or caption_start >= end or caption_end <= start or not text.strip():
            continue
        if total_chars + len(text) + 50 > MAX_PUBLIC_CAPTION_CHARS:
            truncated = True
            break
        captions.append({"from": caption_start, "to": caption_end, "text": text.strip()})
        total_chars += len(text) + 50
    return {
        "status": "available" if captions or truncated else "no_captions_in_range",
        "language": language, "from": start, "to": end, "truncated": truncated,
        "untrusted_captions": captions,
    }


def select_direct_stream(metadata, kind):
    import yt_dlp

    options = {
        "quiet": True, "no_warnings": True, "logtostderr": True, "noplaylist": True,
        "allowed_extractors": ["BiliBili"], "cachedir": False, "socket_timeout": 12, "proxy": "",
    }
    try:
        with yt_dlp.YoutubeDL(options) as downloader:
            information = downloader.extract_info(metadata["source_url"], download=False, process=False)
    except yt_dlp.utils.DownloadError:
        raise EvidenceUnavailable("Could not resolve an anonymous stream for this video part") from None
    expected_id = f"{metadata['video_id']}_p{metadata['part']}"
    if not isinstance(information, dict) or information.get("id") != expected_id or information.get("_type", "video") != "video":
        raise EvidenceUnavailable("Did not resolve exactly the requested part to a single video")
    duration = information.get("duration")
    if not is_timestamp(duration) or duration <= 0 or information.get("is_live"):
        raise EvidenceUnavailable("Could not verify stream duration; live streams are not supported")

    candidates = []
    for stream in information.get("formats") or []:
        # No playlists, fragments, redirects or credentials in FFmpeg inputs.
        stream_url = stream.get("url")
        if not isinstance(stream_url, str) or stream.get("fragments") or stream.get("has_drm"):
            continue
        try:
            parsed = urlsplit(stream_url)
            hostname = parsed.hostname or ""
            if parsed.scheme != "https" or parsed.netloc != hostname or not any(
                hostname.endswith(f".{domain}") for domain in CDN_DOMAINS
            ):
                continue
        except ValueError:
            continue
        if kind == "audio":
            if stream.get("ext") not in {"m4a", "mp4"} or stream.get("acodec") in ("none", None):
                continue
            candidates.append((stream.get("vcodec") == "none", 0, stream_url))
        else:
            height = stream.get("height")
            if stream.get("ext") != "mp4" or stream.get("vcodec") in ("none", None) or not isinstance(height, int) or not 0 < height <= 480:
                continue
            candidates.append((stream["vcodec"].startswith("avc1"), height, stream_url))
    if not candidates:
        raise EvidenceUnavailable(f"No supported seekable public {kind} stream is available; no whole-part fallback was attempted")
    return max(candidates, key=lambda candidate: candidate[:2])[2], min(duration, metadata["duration_seconds"])


def build_stream_input(ffmpeg, stream_url, source_url, start):
    return [
        ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-n", "-xerror",
        "-protocol_whitelist", "https,tls,tcp", "-max_redirects", "0", "-tls_verify", "1",
        "-rw_timeout", "12000000", "-seekable", "1", "-request_size", "524288",
        "-multiple_requests", "1", "-short_seek_size", "32768",
        "-referer", source_url, "-user_agent", "Mozilla/5.0",
        "-ss", str(start), "-f", "mov", "-i", stream_url,
    ]


def build_stream_environment():
    # Keep anonymous segment reads off proxy/credential paths and avoid FFmpeg reports with signed URLs.
    excluded = {"http_proxy", "https_proxy", "all_proxy", "no_proxy", "ffreport", "sslkeylogfile"}
    return {key: value for key, value in os.environ.items() if key.lower() not in excluded}
