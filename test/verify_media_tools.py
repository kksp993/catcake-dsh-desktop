"""Offline boundary and decoding checks; never contacts video services."""

from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

import media_tools
import bilibili_evidence


class MediaBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.previous_workspace = media_tools.workspace_root
        self.addCleanup(setattr, media_tools, "workspace_root", self.previous_workspace)
        self.test_root = Path(self.temporary_directory.name).resolve()
        media_tools.workspace_root = self.test_root / "workspace"
        media_tools.workspace_root.mkdir()

    def test_rejects_existing_outside_file_and_url_identifier(self):
        outside_file = self.test_root / "outside.wav"
        outside_file.write_bytes(b"not audio")
        with self.assertRaises(ValueError):
            media_tools.resolve_media("../outside.wav")
        with self.assertRaises(ValueError):
            media_tools.resolve_media(str(outside_file))
        with self.assertRaises(ValueError):
            media_tools.download_bilibili_media("http://127.0.0.1/private")

    def test_invalid_ranges_fail_before_transcription(self):
        source = media_tools.workspace_root / "audio.wav"
        source.write_bytes(b"placeholder")
        with self.assertRaises(ValueError):
            media_tools.transcribe_media("audio.wav", duration_seconds=601)
        with self.assertRaises(ValueError):
            media_tools.extract_video_frames("audio.wav", [-1])
        with self.assertRaises(ValueError):
            media_tools.extract_video_frames("audio.wav", list(range(7)))

    def test_analysis_does_not_fall_back_to_whole_part(self):
        with patch.object(media_tools, "run_worker") as run_worker:
            result = media_tools.download_bilibili_media("BV1TEST00001")
        self.assertEqual(result["status"], "unavailable")
        run_worker.assert_not_called()

        with patch.object(media_tools, "read_public_part") as read_public_part:
            with self.assertRaisesRegex(bilibili_evidence.EvidenceUnavailable, "60 seconds"):
                media_tools.download_clip({
                    "video_id": "BV1TEST00001", "part": 1, "kind": "video",
                    "start_seconds": 1200, "end_seconds": 1261,
                })
        read_public_part.assert_not_called()

    def test_public_subtitles_return_only_matching_time_evidence(self):
        metadata = {"video_id": "BV1TEST00001", "content_id": 42}
        subtitle_url = "https://aisubtitle.hdslb.com/bfs/ai_subtitle/example.json"
        player = {"code": 0, "data": {"subtitle": {"subtitles": [
            {"lan": "ai-zh", "subtitle_url": subtitle_url},
        ]}}}
        track = {"body": [
            {"from": 0, "to": 1, "content": "too early"},
            {"from": 9, "to": 11, "content": "overlaps range"},
            {"from": 14, "to": 15, "content": "too late"},
        ]}
        with patch.object(bilibili_evidence, "request_json", side_effect=[(player, {}), (track, {})]) as fetch:
            result = bilibili_evidence.read_public_subtitles(metadata, 10, 14)
        self.assertEqual(result["untrusted_captions"], [{"from": 9, "to": 11, "text": "overlaps range"}])
        self.assertTrue(all(not call.kwargs for call in fetch.call_args_list))

    def test_extracts_valid_image_and_rejects_missing_frame(self):
        video_path = media_tools.workspace_root / "synthetic.mp4"
        subprocess.run([
            media_tools.get_ffmpeg(), "-nostdin", "-loglevel", "error", "-n",
            "-f", "lavfi", "-i", "color=c=blue:s=160x90:d=1",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video_path),
        ], capture_output=True, check=True, timeout=30)
        result = media_tools.extract_video_frames("synthetic.mp4", [0])
        frame_path = media_tools.workspace_root / result["frame_paths"][0]
        with Image.open(frame_path) as frame:
            self.assertEqual(frame.size, (960, 540))
            frame.verify()
        with self.assertRaises(RuntimeError):
            media_tools.extract_video_frames("synthetic.mp4", [10])


if __name__ == "__main__":
    unittest.main()
