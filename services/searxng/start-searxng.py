"""Run the pinned SearXNG checkout with a private, loopback-only HTTP listener."""

import os
from pathlib import Path
import secrets
import sys
from urllib.request import getproxies

from waitress import serve


def start_server() -> None:
    install_root = Path(__file__).resolve().parent
    source_root = install_root / "searxng-runtime" / "searxng-searxng-4101794"
    os.environ["SEARXNG_SETTINGS_PATH"] = str(install_root / "searxng-settings.yml")
    os.environ["SEARXNG_SECRET"] = secrets.token_hex(32)
    sys.path.insert(0, str(source_root))

    # SearXNG builds its client pool when webapp is imported. Respect explicit
    # outgoing settings first, then the process or Windows proxy, in memory only.
    from searx import settings

    outgoing = settings["outgoing"]
    if not outgoing.get("proxies"):
        proxies = getproxies()
        if proxies.get("no", "").strip() != "*":
            outgoing["proxies"] = {
                scheme: address
                for scheme, address in proxies.items()
                if scheme in ("http", "https", "all") and address
            } or None

    from searx.webapp import app

    print("SearXNG listening on http://127.0.0.1:18754", flush=True)
    serve(app, host="127.0.0.1", port=18754, threads=4)


if __name__ == "__main__":
    start_server()
