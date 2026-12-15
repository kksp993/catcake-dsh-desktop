"""Download and verify the reviewed 34.4 GB model; requires explicit consent."""

import argparse
import hashlib
from pathlib import Path
import time

MODEL_REPOSITORY = "jesdga/Qwen4-35B-A3B-Basalt"
MODEL_REVISION = "3d1e574e197542d0609eb1a29729cdb6e8498602"
MODEL_FILENAME = "Qwen4-35B-A3B-NVFP4.basalt"
MODEL_SHA256 = "09bc931b1a7b8e2544fcc2b9d8c567f72e778fd4b4cbad0d7c21f7a74e3d07c0"


def download_model():
    import httpx

    model_directory = Path(__file__).resolve().parent / "models"
    model_directory.mkdir(exist_ok=True)
    destination = model_directory / MODEL_FILENAME
    partial_path = destination.with_suffix(".basalt.partial")
    if not destination.exists():
        address = f"https://huggingface.co/{MODEL_REPOSITORY}/resolve/{MODEL_REVISION}/{MODEL_FILENAME}"
        offset = partial_path.stat().st_size if partial_path.exists() else 0
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        with httpx.Client(follow_redirects=True, timeout=120) as client:
            with client.stream("GET", address, headers=headers) as response:
                response.raise_for_status()
                if offset and response.status_code != 206:
                    raise RuntimeError("Server did not honor resume range; partial file preserved")
                if offset and not response.headers.get("content-range", "").startswith(f"bytes {offset}-"):
                    raise RuntimeError("Unexpected resume offset; refusing corrupt append")
                total_bytes = offset + int(response.headers.get("content-length", "0"))
                last_report = 0.0
                with partial_path.open("ab" if offset else "wb") as output:
                    for chunk in response.iter_bytes(chunk_size=4 * 1024 * 1024):
                        output.write(chunk)
                        offset += len(chunk)
                        if time.monotonic() - last_report >= 10:
                            print(f"Downloaded {offset / 1024**3:.2f} / {total_bytes / 1024**3:.2f} GiB", flush=True)
                            last_report = time.monotonic()
    print("Download complete. Verifying full SHA-256...", flush=True)
    verification_path = destination if destination.exists() else partial_path
    with verification_path.open("rb") as model_file:
        actual_digest = hashlib.file_digest(model_file, "sha256").hexdigest()
    if actual_digest != MODEL_SHA256:
        raise RuntimeError("Model SHA-256 mismatch; do not start the engine")
    if verification_path == partial_path:
        partial_path.rename(destination)
    print(f"Verified: {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--confirm-34gb-download", action="store_true")
    if not parser.parse_args().confirm_34gb_download:
        parser.error("Pass --confirm-34gb-download to authorize the large download")
    download_model()
