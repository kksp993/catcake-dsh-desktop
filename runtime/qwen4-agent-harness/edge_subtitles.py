"""Use authorized Edge Bilibili cookies in memory for read-only CC requests."""

import asyncio
import json
import os
from pathlib import Path
import sqlite3
import sys
import time

PROJECT_DIRECTORY = Path(__file__).resolve().parent
SKILL_DIRECTORY = Path.home() / ".cursor" / "skills" / "bilibili-skills"
VIDEO_IDENTIFIERS = ["BV1u1kQzQEJG", "BV1zcktzeEwL", "BV1GKkYziEq8", "BV1pZCGzPEut"]


def read_bilibili_session():
    import browser_cookie3

    edge_directory = Path(os.environ["LOCALAPPDATA"]) / "Microsoft" / "Edge" / "User Data"
    if not edge_directory.is_dir():
        print("EDGE_PROFILE_NOT_FOUND")
        return None
    profiles = sorted(
        directory for directory in edge_directory.iterdir()
        if directory.is_dir() and (directory.name == "Default" or directory.name.startswith("Profile "))
    )
    for profile in profiles:
        cookie_path = profile / "Network" / "Cookies"
        if not cookie_path.is_file():
            continue
        try:
            # No database copy, lock bypass, shadow copy or unrelated-domain query.
            with sqlite3.connect(cookie_path.as_uri() + "?mode=ro", uri=True, timeout=2) as database:
                records = database.execute(
                    "SELECT host_key, name, value, encrypted_value, expires_utc FROM cookies "
                    "WHERE (host_key = 'bilibili.com' OR host_key LIKE '%.bilibili.com') "
                    "AND name IN ('SESSDATA', 'buvid3')"
                ).fetchall()
                integrity_check = browser_cookie3.ChromiumBased._has_integrity_check_for_cookie_domain(database)
            if not records:
                print(f"{profile.name}: NO_BILIBILI_SESSION")
                continue
            current_chromium_time = (time.time() + 11644473600) * 1000000
            records = [record for record in records if not record[4] or record[4] > current_chromium_time]
            if any(record[1] == "SESSDATA" and record[3].startswith(b"v20") for record in records):
                print(f"{profile.name}: EDGE_APP_BOUND_ENCRYPTION; no bypass attempted")
                continue
            decryptor = browser_cookie3.Edge(
                cookie_file=str(cookie_path), domain_name="bilibili.com",
                key_file=str(edge_directory / "Local State"),
            )
            cookies = {
                name: decryptor._decrypt(value, encrypted_value, integrity_check)
                for host, name, value, encrypted_value, expiration in records
            }
            if cookies.get("SESSDATA"):
                print(f"{profile.name}: BILIBILI_SESSION_AVAILABLE_IN_MEMORY")
                return cookies
        except (sqlite3.Error, PermissionError):
            print(f"{profile.name}: EDGE_DATABASE_LOCKED_OR_UNREADABLE; browser left running")
        except Exception:
            # Never emit a credential-bearing exception or database contents.
            print(f"{profile.name}: COOKIE_DECRYPTION_UNAVAILABLE; no bypass attempted")
    return None


async def fetch_subtitles(cookies):
    sys.path.insert(0, str(SKILL_DIRECTORY))
    from src.auth import BilibiliAuth
    from src.subtitle import SubtitleDownloader

    credential = BilibiliAuth(sessdata=cookies["SESSDATA"], buvid3=cookies.get("buvid3"), persist=False)
    # Do not inherit unrelated saved/environment credentials or write permissions.
    credential.bili_jct = None
    credential.dedeuserid = None
    credential.ac_time_value = None
    subtitles = SubtitleDownloader(auth=credential)
    for video_identifier in VIDEO_IDENTIFIERS:
        try:
            metadata = await asyncio.wait_for(subtitles.list(video_identifier), timeout=60)
            if not metadata.get("success"):
                print(f"{video_identifier}: SUBTITLE_API_UNAVAILABLE")
                continue
            tracks = metadata.get("subtitles", [])
            print(f"{video_identifier}: {len(tracks)} subtitle tracks")
            if not tracks:
                continue
            language = next((track["lan"] for track in tracks if "zh" in (track.get("lan") or "")), tracks[0]["lan"])
            output_directory = PROJECT_DIRECTORY / "research" / video_identifier / "cc"
            result = await asyncio.wait_for(subtitles.download(
                url=video_identifier, language=language, format="json", output_dir=str(output_directory),
            ), timeout=120)
            if result.get("success") and result.get("source") == "cc":
                provenance = {"source": "bilibili_cc", "language": result.get("language"), "entries": result.get("entries")}
                (output_directory / "provenance.json").write_text(json.dumps(provenance, indent=2), encoding="utf-8")
                print(f"{video_identifier}: CC_SAVED ({result.get('entries')} entries)")
            else:
                print(f"{video_identifier}: CC_DOWNLOAD_UNAVAILABLE")
        except Exception:
            print(f"{video_identifier}: REQUEST_FAILED; sensitive error details suppressed")
        await asyncio.sleep(2)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    session = read_bilibili_session()
    if session:
        asyncio.run(fetch_subtitles(session))
    else:
        print("NO_USABLE_SESSION: no cookie values printed, exported or saved")
