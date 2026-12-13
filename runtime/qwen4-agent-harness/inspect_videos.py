"""Create timestamped video frames and optional local ASR evidence."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw

RESEARCH_DIRECTORY = Path(__file__).resolve().parent / "research"
VIDEO_TIMESTAMPS = {
    "BV1u1kQzQEJG": [30, 100, 210, 270, 370, 450],
    "BV1zcktzeEwL": [25, 80, 150, 220, 300, 390],
    "BV1GKkYziEq8": [15, 50, 90, 130, 180, 230],
    "BV1pZCGzPEut": [50, 250, 390, 770, 830, 890],
}


def create_contact_sheet(video_identifier, manifest):
    video_path = manifest.get("merged_path") or manifest.get("video_path")
    if not video_path:
        raise RuntimeError(f"No downloaded video for {video_identifier}")
    output_directory = RESEARCH_DIRECTORY / video_identifier
    contact_sheet = Image.new("RGB", (1920, 1710), "white")
    for frame_index, timestamp in enumerate(VIDEO_TIMESTAMPS[video_identifier]):
        frame_path = output_directory / f"frame-{timestamp:04d}.png"
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-n",
            "-ss", str(timestamp), "-i", video_path,
            "-frames:v", "1", "-vf", "scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2",
            str(frame_path),
        ], check=True)
        column_offset = (frame_index % 2) * 960
        row_offset = (frame_index // 2) * 570
        with Image.open(frame_path) as frame:
            contact_sheet.paste(frame, (column_offset, row_offset + 30))
        ImageDraw.Draw(contact_sheet).text(
            (column_offset + 10, row_offset + 8),
            f"{video_identifier} {timestamp // 60:02d}:{timestamp % 60:02d}", fill="black",
        )
    destination = output_directory / "contact-sheet.jpg"
    contact_sheet.save(destination, quality=92)
    print(destination, flush=True)


def transcribe_audio(video_identifier, manifest, model):
    import numpy

    audio_path = manifest.get("audio_path") or manifest.get("file_path")
    # Decode with FFmpeg: current PyAV removed an argument used by faster-whisper.
    decoded_audio = subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", audio_path,
        "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1",
    ], check=True, stdout=subprocess.PIPE).stdout
    audio_samples = numpy.frombuffer(decoded_audio, dtype=numpy.float32)
    segments, information = model.transcribe(
        audio_samples, language="zh", beam_size=5, vad_filter=True,
        initial_prompt="Qwen4, Basalt, Strata, NVFP4, GGUF, Harness, pi-agent, DFlash, MTP, KV cache.",
    )
    destination = RESEARCH_DIRECTORY / video_identifier / "transcript-asr.txt"
    with destination.open("x", encoding="utf-8") as output:
        output.write("Source: local faster-whisper ASR, not official CC; technical terms may be wrong.\n")
        for segment in segments:
            line = f"[{segment.start:07.1f} - {segment.end:07.1f}] {segment.text.strip()}"
            output.write(line + "\n")
            output.flush()
            print(f"{video_identifier} {line}", flush=True)
    print(f"Completed {video_identifier}; duration={information.duration:.1f}s", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["frames", "transcribe"])
    parser.add_argument("videos", nargs="+", choices=list(VIDEO_TIMESTAMPS))
    parser.add_argument("--model", default="base", choices=["base", "small", "medium"])
    arguments = parser.parse_args()
    transcription_model = None
    if arguments.mode == "transcribe":
        from faster_whisper import WhisperModel

        transcription_model = WhisperModel(arguments.model, device="cpu", compute_type="int8", cpu_threads=12)
    for video_identifier in arguments.videos:
        manifest = json.loads((RESEARCH_DIRECTORY / (video_identifier + "-download.json")).read_text(encoding="utf-8"))
        if arguments.mode == "frames":
            create_contact_sheet(video_identifier, manifest)
        else:
            transcribe_audio(video_identifier, manifest, transcription_model)
