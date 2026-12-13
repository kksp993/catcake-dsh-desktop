"""Authorize one subtitle-fetch session by QR without saving credentials."""

import asyncio
import os
from pathlib import Path
import sys

from edge_subtitles import fetch_subtitles

SKILL_DIRECTORY = Path.home() / ".cursor" / "skills" / "bilibili-skills"
sys.path.insert(0, str(SKILL_DIRECTORY))
from src.auth import BilibiliAuth
from src.login_manager import LoginManager


class EphemeralLoginManager(LoginManager):
    def _save_credentials_to_default_file(self):
        # Upstream otherwise saves credentials even when auth.persist is false.
        pass


async def authorize_and_fetch():
    authentication = BilibiliAuth(persist=False)
    manager = EphemeralLoginManager(authentication)
    session_id = None
    try:
        result = await manager.qr_start(channel="web")
        if not result.get("success") or not result.get("qr_png_path"):
            print("QR_GENERATION_FAILED", flush=True)
            return
        session_id = result["session_id"]
        image_path = result["qr_png_path"]
        print(f"QR_IMAGE: {image_path}", flush=True)
        os.startfile(image_path)
        print("WAITING_FOR_PHONE_CONFIRMATION (180 seconds)", flush=True)
        outcome = await manager.qr_wait(session_id, max_wait=180)
        if not outcome.get("logged_in"):
            print("LOGIN_NOT_COMPLETED; generate a fresh QR to retry", flush=True)
            return
        print("LOGIN_CONFIRMED; fetching subtitles without saving credentials", flush=True)
        await fetch_subtitles({"SESSDATA": authentication.sessdata, "buvid3": authentication.buvid3})
        print("SUBTITLE_SESSION_FINISHED", flush=True)
    except Exception:
        print("QR_SESSION_FAILED; sensitive exception details suppressed", flush=True)
    finally:
        if session_id:
            manager._cleanup_qr_session(session_id)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(authorize_and_fetch())
