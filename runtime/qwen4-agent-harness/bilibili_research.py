"""Read-only research adapter for the installed HandsomeNPC Bilibili skill."""

import argparse
import asyncio
import html
import json
import re
import sys
from pathlib import Path

SKILL_DIRECTORY = Path.home() / ".cursor" / "skills" / "bilibili-skills"
EVIDENCE_DIRECTORY = Path(__file__).resolve().parent / "research"
sys.path.insert(0, str(SKILL_DIRECTORY))

from main import BilibiliSkills
from bilibili_api import search


def save_evidence(filename, payload):
    EVIDENCE_DIRECTORY.mkdir(parents=True, exist_ok=True)
    destination = EVIDENCE_DIRECTORY / filename
    destination.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return destination


async def run_research(arguments):
    credential_path = Path.home() / ".hermes" / "bilibili-credentials.json"
    application = BilibiliSkills(
        credential_file=str(credential_path) if credential_path.exists() else None,
        persist=False,
    )
    if arguments.action == "search":
        for keyword in arguments.targets:
            try:
                response = await asyncio.wait_for(
                    search.search_by_type(keyword, search_type=search.SearchObjectType.VIDEO),
                    timeout=60,
                )
                results = [
                    {
                        "bvid": video.get("bvid"),
                        "title": html.unescape(re.sub("<[^>]+>", "", video.get("title", ""))),
                        "author": video.get("author"),
                        "duration": video.get("duration"),
                        "description": video.get("description"),
                        "pubdate": video.get("pubdate"),
                    }
                    for video in response.get("result", [])[:arguments.limit]
                ]
                payload = {"keyword": keyword, "source": "bilibili_api.search", "results": results}
            except Exception as error:
                payload = {"keyword": keyword, "error": str(error)}
            filename = "search-" + re.sub(r"[^\w-]", "_", keyword) + ".json"
            save_evidence(filename, payload)
            print(json.dumps(payload, ensure_ascii=False), flush=True)
            await asyncio.sleep(2)
        return

    for video_identifier in arguments.targets:
        if not re.fullmatch(r"BV[0-9A-Za-z]{10}", video_identifier):
            raise ValueError("Expected a Bilibili BV identifier")
        output_directory = EVIDENCE_DIRECTORY / video_identifier
        output_directory.mkdir(parents=True, exist_ok=True)
        if arguments.action == "inspect":
            metadata = await asyncio.wait_for(
                application.execute("downloader", "get_info", url=video_identifier), timeout=60
            )
            subtitles = await asyncio.wait_for(
                application.execute("subtitle", "list", url=video_identifier), timeout=60
            )
            save_evidence(video_identifier + "-metadata.json", metadata)
            save_evidence(video_identifier + "-subtitle-status.json", subtitles)
            information = metadata.get("info", {})
            print(json.dumps({
                "bvid": video_identifier, "title": information.get("title"),
                "duration": information.get("duration"), "description": information.get("desc"),
                "subtitle_status": subtitles,
            }, ensure_ascii=False), flush=True)
            if subtitles.get("count", 0):
                result = await asyncio.wait_for(application.execute(
                    "subtitle", "download", url=video_identifier,
                    format="json", output_dir=str(output_directory),
                ), timeout=120)
                save_evidence(video_identifier + "-subtitle-download.json", result)
                print(json.dumps(result, ensure_ascii=False), flush=True)
        else:
            result = await asyncio.wait_for(application.execute(
                "downloader", "download", url=video_identifier,
                quality="480p", fmt="mp3" if arguments.action == "audio" else "mp4",
                output_dir=str(output_directory),
            ), timeout=600)
            save_evidence(video_identifier + "-download.json", result)
            print(json.dumps(result, ensure_ascii=False), flush=True)
        await asyncio.sleep(2)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["search", "inspect", "audio", "video"])
    parser.add_argument("targets", nargs="+")
    parser.add_argument("--limit", type=int, default=12)
    asyncio.run(run_research(parser.parse_args()))
